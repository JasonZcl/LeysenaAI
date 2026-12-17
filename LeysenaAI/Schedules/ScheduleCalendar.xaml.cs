using System.Globalization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;

namespace LeysenaAI;

internal sealed partial class ScheduleCalendar : UserControl
{
    private static readonly CultureInfo Chinese = CultureInfo.GetCultureInfo("zh-CN");
    private DateTime _selected = DateTime.Today;
    private DateTime _month;
    private bool _months;
    private DateTime? _minimum;
    internal event EventHandler? DateChosen;
    internal DateTime SelectedDate => _selected;

    public ScheduleCalendar()
    {
        InitializeComponent();
        foreach (var name in "一二三四五六日")
        {
            var day = new TextBlock { Text = name.ToString(), FontSize = 12, HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center };
            day.SetResourceReference(ForegroundProperty, "MutedBrush");
            Week.Children.Add(day);
        }
        for (var i = 0; i < 42; ++i)
        {
            var button = new Button { Style = (Style)FindResource("CalendarCell") };
            button.Click += Day_Click;
            Days.Children.Add(button);
        }
        for (var i = 1; i <= 12; ++i)
        {
            var button = new Button { Content = $"{i} 月", Style = (Style)FindResource("CalendarAction"), Margin = new Thickness(4) };
            button.Click += Month_Click;
            Months.Children.Add(button);
        }
        ShowDate(_selected);
    }

    internal void ShowDate(DateTime date)
    {
        _selected = date.Date;
        Display(date, false);
    }

    internal void SetMinimum(DateTime? minimum)
    {
        if (minimum == _minimum) return;
        _minimum = minimum;
        Display(_month, _months);
    }

    internal void RefreshToday() => Display(_month, _months);

    private void Display(DateTime date, bool monthPicker)
    {
        _month = new DateTime(date.Year, date.Month, 1);
        _months = monthPicker;
        DayView.Visibility = _months ? Visibility.Collapsed : Visibility.Visible;
        Months.Visibility = _months ? Visibility.Visible : Visibility.Collapsed;
        MonthLabel.Text = _month.ToString(_months ? "yyyy 年" : "yyyy 年 M 月", Chinese);
        Label(Period, _months ? "返回月历" : "选择月份");
        Label(Previous, _months ? "上一年" : "上个月");
        Label(Next, _months ? "下一年" : "下个月");
        Previous.IsEnabled = _month.Year > 1 || !_months && _month.Month > 1;
        Next.IsEnabled = _month.Year < 9999 || !_months && _month.Month < 12;
        if (_months)
        {
            for (int i = 0; i < 12; ++i)
            {
                var button = (Button)Months.Children[i];
                var current = _month.Month == i + 1;
                button.IsTabStop = current;
                button.SetResourceReference(ForegroundProperty, current ? "AccentBrush" : "TextBrush");
                if (current) button.SetResourceReference(BackgroundProperty, "AccentLightBrush");
                else button.ClearValue(BackgroundProperty);
            }
            return;
        }

        var today = DateTime.Today;
        var start = DateOnly.FromDateTime(_month).DayNumber - ((int)_month.DayOfWeek + 6) % 7;
        Button? tabStop = null;
        for (var i = 0; i < Days.Children.Count; ++i)
        {
            var button = (Button)Days.Children[i];
            var valid = start + i >= 0 && start + i <= DateOnly.MaxValue.DayNumber;
            button.Visibility = valid ? Visibility.Visible : Visibility.Hidden;
            button.IsTabStop = false;
            if (!valid) continue;
            var day = DateOnly.FromDayNumber(start + i).ToDateTime(TimeOnly.MinValue);
            button.CommandParameter = day;
            button.Content = day.Day.ToString(CultureInfo.InvariantCulture);
            button.IsEnabled = !_minimum.HasValue || day >= _minimum;
            button.Tag = day == _selected ? "Selected" : day == today ? "Today" : day.Month != date.Month ? "Outside" : "";
            AutomationProperties.SetName(button, day.ToString("yyyy年M月d日 ddd", Chinese) +
                (day == today ? " 今天" : "") + (day == _selected ? " 已选择" : ""));
            if (button.IsEnabled && (day == _selected || tabStop == null && day.Month == date.Month)) tabStop = button;
        }
        if (tabStop != null) tabStop.IsTabStop = true;
        Label(NextMonday, "下周一 · " + MondayAfter(today).ToString("M 月 d 日", Chinese));
    }

    private static void Label(Button button, string text)
    {
        button.ToolTip = text;
        AutomationProperties.SetName(button, text);
    }

    private void Choose(DateTime value)
    {
        if (_minimum.HasValue && value < _minimum.Value) return;
        ShowDate(value);
        DateChosen?.Invoke(this, EventArgs.Empty);
    }

    private static DateTime MondayAfter(DateTime value) => value.AddDays(7 - ((int)value.DayOfWeek + 6) % 7);

    private void Shortcut_Click(object sender, RoutedEventArgs e)
    {
        var today = DateTime.Today;
        Choose(sender == Today ? today : sender == Tomorrow ? today.AddDays(1) : MondayAfter(today));
        FocusCurrent();
    }

    private void Day_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { CommandParameter: DateTime day }) return;
        Choose(day);
        FocusCurrent();
    }

    internal void FocusCurrent()
    {
        var grid = _months ? Months : Days;
        grid.Children.OfType<Button>().FirstOrDefault(b => b.IsTabStop && b.IsEnabled)?.Focus();
    }

    private void Month_Click(object sender, RoutedEventArgs e)
    {
        Display(new DateTime(_month.Year, Months.Children.IndexOf((Button)sender) + 1, 1), false);
        FocusCurrent();
    }

    private void Period_Click(object sender, RoutedEventArgs e)
    {
        Display(_month, !_months);
        FocusCurrent();
    }

    private void Move_Click(object sender, RoutedEventArgs e)
    {
        var direction = sender == Next ? 1 : -1;
        Display(_month.AddMonths(_months ? direction * 12 : direction), _months);
    }

    private void Grid_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.OriginalSource is not Button focused || Keyboard.Modifiers != ModifierKeys.None) return;
        if (e.Key == Key.Escape && _months)
        {
            e.Handled = true;
            Display(_month, false);
            Period.Focus();
            return;
        }
        if (e.Key is not (Key.Left or Key.Right or Key.Up or Key.Down or Key.PageDown or Key.PageUp or Key.Home or Key.End)) return;
        e.Handled = true;
        var delta = e.Key switch
        {
            Key.Left => -1, Key.Right => 1, Key.Up => _months ? -3 : -7, Key.Down => _months ? 3 : 7,
            Key.PageUp => -1, Key.PageDown => 1, _ => 0
        };
        try
        {
            if (_months)
            {
                var month = new DateTime(_month.Year, Months.Children.IndexOf(focused) + 1, 1);
                var target = e.Key switch
                {
                    Key.Home => new DateTime(month.Year, 1, 1), Key.End => new DateTime(month.Year, 12, 1),
                    Key.PageUp or Key.PageDown => month.AddYears(delta), _ => month.AddMonths(delta)
                };
                Display(target, true);
                FocusCurrent();
            }
            else if (focused.CommandParameter is DateTime day)
            {
                var target = e.Key switch
                {
                    Key.Home => _month, Key.End => new DateTime(_month.Year, _month.Month, DateTime.DaysInMonth(_month.Year, _month.Month)),
                    Key.PageUp or Key.PageDown => day.AddMonths(delta), _ => day.AddDays(delta)
                };
                if (target < _minimum) return;
                if (target.Month != _month.Month || target.Year != _month.Year) Display(target, false);
                Days.Children.OfType<Button>().FirstOrDefault(b => Equals(b.CommandParameter, target))?.Focus();
            }
        }
        catch (ArgumentOutOfRangeException) { /* First or last representable month. */ }
    }
}
